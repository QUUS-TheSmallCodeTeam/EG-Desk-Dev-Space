// T3는 대화를 다시 열 때 그 대화가 띄운 프로세스를 모두 끈다. 명령이 끝나는지 지켜보던 프로세스가 함께 꺼져도
// 차례는 그 대화의 다음 훅, 차례를 기다리는 다른 대화, 만료 시각 가운데 먼저 오는 때에 돌아와야 한다.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openTeamDatabase } from '../src/schema.mjs'
import { observeCommand } from '../src/team-command-observer.mjs'
import { openJobs } from '../src/team-command-state.mjs'
import { waitForTurn } from '../src/team-watch.mjs'
import { PLUGIN_ROOT, WRAPPER } from './helpers.mjs'
import { talks, until } from './team-talks.mjs'

/** T3가 하는 대로, 환경변수에 그 대화의 표시가 남은 프로세스를 모두 끈다. 끈 수를 준다. */
function closeTalk({ thread }) {
  const show = process.platform === 'darwin' ? ['-Ewwax', '-o', 'pid=,command='] : ['axeww', '-o', 'pid=,command=']
  const found = execFileSync('ps', show, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')
    .filter(line => line.includes('T3CODE_THREAD_ID=' + thread)).map(line => Number.parseInt(line, 10))
  for (const pid of found) process.kill(pid, 'SIGKILL')
  return found.length
}

/** 훅이 적어 둔 명령을 20분 전에 시작한 것으로 만든다. */
function backdate(dir) {
  const db = openTeamDatabase(dir)
  try { db.exec("UPDATE local_team_command_memos SET value=json_set(value,'$.at',json_extract(value,'$.at')-1200000) WHERE key GLOB 'job:*'") } finally { db.close() }
}

/** 명령이 도는 사이 main 차례의 시간이 지난 것으로 만든다. */
function lapse(dir) {
  const db = openTeamDatabase(dir)
  try { db.prepare("UPDATE release_coord_leases SET until=? WHERE resource='main'").run(Date.now() - 1) } finally { db.close() }
}

for (const engine of ['claude', 'codex', 'antigravity']) {
  test(engine + ': 지켜보던 프로세스까지 꺼져도 대화를 다시 열면 차례가 돌아온다', async t => {
    const { talk } = talks(t)
    const mine = talk(engine, '내 작업')
    assert.match(await mine.before('gh pr merge 5 --merge', 'cut'), /main 차례를 잡았습니다/)
    assert.equal(closeTalk(mine), 1)
    // 끝난 증거가 없는 동안에는 다른 훅이 와도 남겨 둔다.
    await mine.hook('Stop', engine === 'antigravity' ? {} : { stop_hook_active: false })
    assert.equal((await mine.leases()).length, 1)
    mine.runIs('failed')
    await (engine === 'antigravity' ? mine.hook('PreInvocation', { invocationNum: 0, lastUserInput: '이어서 해 줘' })
      : engine === 'codex' ? mine.hook('UserPromptSubmit', { prompt: '이어서 해 줘' }) : mine.hook('SessionStart', { source: 'resume' }))
    assert.deepEqual(await mine.leases(), [])
  })
}

test('Claude가 새로 뜨면 뒤에서 돌던 명령도 남아 있지 않으므로 그 차례를 돌려준다', async t => {
  const { talk } = talks(t)
  const mine = talk('claude', '내 작업')
  await mine.before('gh pr merge 5 --merge', 'behind', { run_in_background: true })
  assert.equal(closeTalk(mine), 1)
  await mine.hook('SessionStart', { source: 'compact' }) // 같은 프로세스에서 요약만 했다. 명령은 아직 돈다.
  assert.equal((await mine.leases()).length, 1)
  await mine.hook('SessionStart', { source: 'resume' })
  assert.deepEqual(await mine.leases(), [])
})

test('막힌 대화는 이미 끝난 명령의 차례를 그 자리에서 이어 잡고, 끝난 증거가 없으면 만료 시각까지 기다린다', async t => {
  const { talk, dir } = talks(t)
  const holder = talk('codex', '먼저 잡은 대화')
  const mine = talk('claude', '내 작업')
  await mine.hook('SessionStart', { source: 'startup' })
  await holder.before('gh pr merge 7 --squash', 'seven')
  assert.equal(closeTalk(holder), 1)
  assert.match(await mine.before('gh pr merge 8 --merge', 'early'), /「먼저 잡은 대화」 대화가 main 차례를 쓰고 있습니다\(PR 7 병합, 늦어도 (?:\d+\/\d+ )?\d\d:\d\d까지\)/)
  holder.finish('gh pr merge 7 --squash', 'seven', { out: '' })
  assert.match(await mine.before('gh pr merge 8 --merge', 'later'), /main 차례를 잡았습니다/)
  assert.match(await mine.hook('UserPromptSubmit', { prompt: '남은 일을 이어서 해 줘' }), /「먼저 잡은 대화」 대화의 끝난 일: “PR 7을 합쳤습니다”/)
  await mine.after('gh pr merge 8 --merge', 'later', { out: '' })

  await holder.before('gh pr merge 9 --squash', 'nine')
  closeTalk(holder)
  lapse(dir)
  assert.match(await mine.before('gh pr merge 10 --merge', 'expired'), /main 차례를 잡았습니다/)
})

test('Claude에서 제때 돌려준 차례는 말하지 않고, 도는 사이 시간이 지나 남이 이어 잡았을 때만 한 줄로 알린다', async t => {
  const { talk, dir } = talks(t)
  const mine = talk('claude', '오래 걸린 병합')
  const other = talk('claude', '다음 병합')
  await mine.before('gh pr merge 31 --squash', 'quick')
  assert.doesNotMatch(await mine.after('gh pr merge 31 --squash', 'quick', { out: '' }), /main 차례/)
  await mine.before('gh pr merge 32 --squash', 'slow')
  closeTalk(mine) // 지켜보던 쪽이 먼저 닫으면 이 훅은 할 말이 없다.
  lapse(dir)
  assert.match(await other.before('gh pr merge 33 --squash', 'next'), /main 차례를 잡았습니다/)
  assert.match(await mine.after('gh pr merge 32 --squash', 'slow', { out: '' }), /명령이 끝나기 전에 main 차례의 시간이 지나 다른 대화가 차례를 이어 잡았습니다/)
  assert.equal((await other.leases())[0]?.about, '#33', '이어 잡은 대화의 차례까지 풀림')
})

test('차례를 기다리는 명령은 하위 작업자가 막혔을 때도 되고, 쥔 쪽이 소리 없이 끝난 것도 알아챈다', async t => {
  const { talk } = talks(t)
  const holder = talk('claude', '먼저 잡은 대화')
  const mine = talk('codex', '내 작업')
  await holder.before('gh pr merge 7 --squash', 'seven')
  assert.equal(closeTalk(holder), 1)
  // 하위 작업자가 막힌 줄은 그 작업자 이름으로 적힌다. 셸에서 도는 명령은 어느 작업자가 불렀는지 모른다.
  assert.match(await mine.before('gh pr merge 8 --merge', 'eight', { agent: 'kid' }), /team wait main 명령으로 기다립니다/)
  closeTalk(mine) // 막힌 명령을 지켜보는 쪽은 이 시험과 관계없다.
  const waiting = spawn(WRAPPER, ['team', 'wait', 'main'], { env: mine.own, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => waiting.kill())
  let said = ''
  waiting.stdout.setEncoding('utf8').on('data', part => { said += part })
  const closed = once(waiting, 'close')
  await delay(600)
  assert.equal(waiting.exitCode, null)
  holder.finish('gh pr merge 7 --squash', 'seven', { ok: false })
  assert.equal((await closed)[0], 0)
  assert.deepEqual(JSON.parse(said), { ok: true, resource: 'main', ready: true })

  // 뒤에서 기다리는 동안 이 대화의 도구 결과가 "차례가 비었다"는 소식을 먼저 받아 갈 수 있다.
  await holder.team({ action: 'claim', resource: 'db', what: '점검' })
  assert.equal((await mine.team({ action: 'claim', resource: 'db', what: '변경' })).code, 'busy')
  const quiet = waitForTurn(mine.settings, 'db', { timeoutMs: 5000 })
  await delay(100)
  const [{ fence }] = (await holder.leases()).filter(row => row.resource === 'db')
  await holder.team({ action: 'release', resource: 'db', fence })
  await mine.board({ action: 'news' })
  assert.equal((await quiet).ready, true)
  assert.equal((await waitForTurn(mine.settings, 'db')).ready, true) // 비어 있으면 바로 끝난다.
  assert.ok(await until(async () => !(await mine.leases()).length))
})

/** 셸에서 돈 기다림의 종료 코드. ms가 지나도 기다리고 있으면 끄고 0이 아닌 값을 준다. */
async function waited({ own }, ms) {
  const child = spawn(WRAPPER, ['team', 'wait', 'main'], { env: own, stdio: 'ignore' })
  const timer = setTimeout(() => child.kill(), ms)
  try { return (await once(child, 'close'))[0] } finally { clearTimeout(timer) }
}
/** 차례를 기다린 뒤 병합까지 한 줄로 돌리는 명령 */
const chained = number => `"${WRAPPER}" team wait main && gh pr merge ${number} --merge`
const still = (waiting, ms = 700) => Promise.race([waiting.then(() => false), delay(ms, true)])

test('기다림과 할 일을 한 줄로 돌리면 그 명령의 몫으로 잡은 차례를 다시 기다리지 않는다', async t => {
  const board = talks(t)
  const line = chained(8)
  const mine = await Promise.all([['claude'], ['claude', 'kid'], ['codex']].map(async ([engine, agent], i) => {
    const { talk } = i ? talks(t) : board
    const own = talk(engine, '내 작업')
    assert.match(await own.before(line, 'line', { agent }), /main 차례를 잡았습니다/)
    assert.equal(await waited(own, 15_000), 0, `${engine} ${agent ?? ''}`)
    return own
  }))
  const other = board.talk('codex', '다른 대화')
  assert.notEqual(await waited(other, 1500), 0, '다른 대화는 그 명령이 끝날 때까지 기다린다')
  mine[0].finish(line, 'line')
  assert.equal(await waited(other, 15_000), 0)
  // 본 대화가 따로 돌리는 병합은 같은 대화의 하위 작업자도 기다린다.
  await mine[0].before('gh pr merge 9 --merge', 'plain')
  assert.notEqual(await waited(mine[0], 1500), 0)
})

for (const engine of ['claude', 'codex', 'antigravity']) {
  test(engine + ': 남의 차례를 기다린 한 줄 명령은 기다림이 끝날 때 차례를 잡아, 여럿이 기다려도 한쪽씩 지나간다', async t => {
    const { talk, dir } = talks(t)
    const holder = talk('claude', '먼저 잡은 대화')
    const pair = [talk(engine, '내 작업'), talk('claude', '함께 기다린 대화')]
    await holder.before('gh pr merge 7 --squash', 'seven')
    for (const [i, each] of pair.entries()) assert.match(await each.before(chained(8 + i), 'line'), /「먼저 잡은 대화」 대화가 .*이 명령은 그 차례가 빌 때까지 기다렸다가 차례를 잡고 이어집니다\./)
    // 오래 기다려 훅이 띄운 쪽이 지켜보기를 그만둔 뒤에도, 차례를 잡은 때부터 다시 지켜본다.
    for (const each of pair) closeTalk(each)
    backdate(dir)
    const waiting = pair.map(each => waited(each, 60_000))
    assert.ok(await still(Promise.race(waiting)))
    await holder.after('gh pr merge 7 --squash', 'seven', { out: '' })
    const first = await Promise.race(waiting.map(async (each, i) => { await each; return i }))
    for (const i of [first, 1 - first]) {
      assert.equal(await waiting[i], 0)
      assert.equal((await holder.leases())[0]?.session, pair[i].address.session)
      if (i === first) assert.ok(await still(waiting[1 - i]), '뒤에 기다린 대화가 함께 지나감')
      await pair[i].after(chained(8 + i), 'line', { out: '' })
    }
    assert.ok(await until(async () => !(await holder.leases()).length))
  })
}

test('기다렸다가 이어진다는 말은 할 일보다 앞에서 실제로 기다리는 명령에만 붙는다', async t => {
  const { talk } = talks(t)
  await talk('claude', '먼저 잡은 대화').before('gh pr merge 7 --squash', 'seven')
  const wait = `"${WRAPPER}" team wait main`
  const cases = [
    [chained(8), true], [`W="${WRAPPER}"; "$W" team wait main && git push origin main`, true], [`bash -lc '${chained(8)}'`, true],
    ['git commit -m "docs: team wait main 설명" && git push origin main', false], [`echo ${wait} && gh pr merge 8 --merge`, false],
    ['gh pr merge 8 --merge && ' + wait, false], [wait + ' & gh pr merge 8 --merge', false],
  ]
  const mine = cases.map((_, i) => talk('claude', '대화 ' + i))
  const said = await Promise.all(cases.map(([command], i) => mine[i].before(command, 'one')))
  for (const [i, [command, waits]] of cases.entries()) {
    assert.match(said[i], waits ? /까지\)\. 이 명령은 그 차례가 빌 때까지 기다렸다가/ : /까지\)\. 순서를 맞추려면 .+ team wait main 명령으로 기다립니다/, command)
  }
})

test('같은 대화의 하위 작업자 둘이 저마다 한 줄로 돌려도 한쪽씩 지나가고, 끝난 명령의 몫으로는 잡지 않는다', async t => {
  const { talk } = talks(t)
  const mine = talk('claude', '내 작업')
  await mine.before(chained(8), 'one', { agent: 'kid-1' })
  // 한 줄에서 되풀이해 기다려도(for 문) 자기 차례에 막히지 않는다.
  for (let i = 0; i < 2; i++) assert.equal(await waited(mine, 15_000), 0)
  await mine.before(chained(9), 'two', { agent: 'kid-2' })
  await mine.before(chained(10), 'stopped', { agent: 'kid-3' })
  mine.finish(chained(10), 'stopped', { ok: false }) // 사람이 멈춰 시작하지 못했다.
  const second = waited(mine, 60_000)
  assert.ok(await still(second))
  await mine.after(chained(8), 'one', { agent: 'kid-1', out: '' })
  assert.equal(await second, 0)
  assert.equal((await mine.leases())[0]?.about, '#9')
  await mine.after(chained(9), 'two', { agent: 'kid-2', out: '' })
  assert.ok(await until(async () => !(await mine.leases()).length))
  assert.equal(await waited(mine, 15_000), 0)
  assert.deepEqual(await mine.leases(), [])
})

/** 홈에 놓은 고정판. 훅 설정이 부르는 실행 파일과, 옛 판을 치우고 새 판으로 바꾸는 일을 준다. */
function pinnedRelease(home) {
  const base = path.join(fs.realpathSync(home), '.local/share/egdesk-dev-wiki')
  const wrapper = path.join(base, 'bin/egdesk-dev-wiki')
  const at = commit => path.join(base, 'releases', commit.repeat(40))
  const use = commit => {
    fs.rmSync(path.join(base, 'current'), { recursive: true, force: true })
    fs.mkdirSync(path.join(base, 'current'))
    fs.symlinkSync(at(commit), path.join(base, 'current/release'))
  }
  fs.cpSync(PLUGIN_ROOT, path.join(at('a'), 'plugins/egdesk-dev-wiki'), { recursive: true, filter: file => file !== path.join(PLUGIN_ROOT, 'tests') })
  fs.mkdirSync(path.dirname(wrapper))
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'src/install/launcher.sh'), wrapper)
  fs.chmodSync(wrapper, 0o700)
  fs.symlinkSync(process.execPath, path.join(base, 'node'))
  use('a')
  return { wrapper, update() { fs.renameSync(at('a'), at('b')); use('b') } }
}

test('막힌 대화에는 그 엔진이 답을 끝낸 뒤에도 이어지는지에 맞춰, 기다리는 명령을 언제 돌릴지 알린다', async t => {
  const { talk } = talks(t)
  await talk('claude', '먼저 잡은 대화').before('gh pr merge 7 --squash', 'seven')
  const behind = /team wait main 명령으로 기다립니다\. .*뒤에서 돌려 두면 답을 끝낸 뒤라도 차례가 빌 때 이 대화가 이어집니다\./
  for (const [engine, when] of [['claude', behind], ['antigravity', behind], ['codex', /team wait main 명령으로 기다립니다\. .*미룬 일이 있으면 답을 끝내기 전에 기다립니다\./]]) {
    assert.match(await talk(engine, engine + ' 대화').before('gh pr merge 8 --merge', 'eight'), when, engine)
  }
})

test('남이 쥔 동안 그대로 돌린 명령이 아직 돌고 있거나 이미 됐으면, 차례가 비었으니 다시 돌리라고 하지 않는다', async t => {
  const { talk } = talks(t)
  const holder = talk('claude', '먼저 잡은 대화')
  const command = 'gh pr merge 8 --merge'
  await holder.before('gh pr merge 7 --squash', 'seven')
  const cases = ['claude', 'codex', 'antigravity'].flatMap(engine => [['도는 중'], ['됐음', { out: '' }], ['실패', { ok: false }]]
    .map(([name, end]) => ({ name: engine + ' ' + name, end, mine: talk(engine, engine + ' ' + name) })))
  await Promise.all(cases.map(({ mine }) => mine.before(command, 'eight', mine.engine === 'claude' && { run_in_background: true })))
  for (const { mine } of cases) closeTalk(mine) // 지켜보던 쪽이 끝을 알아채기 전에 훅이 먼저 온 때를 본다.
  await holder.after('gh pr merge 7 --squash', 'seven', { out: '' })
  for (const { name, end, mine } of cases) {
    if (end) mine.finish(command, 'eight', end)
    const said = !end && mine.engine === 'codex' ? await mine.hook('UserPromptSubmit', { prompt: '어디까지 됐는지 알려 줘' }) : await mine.before('git status', 'next')
    assert.equal(/main 차례가 비었습니다/.test(said), end?.ok === false, name + ': ' + said)
  }
})

test('차례를 기다리는 명령은 받은 그대로 어느 대화의 셸에서나 돈다', async t => {
  const { talk, repo } = talks(t)
  const holder = talk('codex', '먼저 잡은 대화')
  await holder.before('gh pr merge 7 --squash', 'seven')
  const release = pinnedRelease(repo.env.HOME)
  const waits = await Promise.all([['claude'], ['claude', release], ['codex', release], ['antigravity', release]].map(async ([engine, { wrapper } = {}]) => {
    const mine = talk(engine, '기다리는 대화', { wrapper })
    const [, command] = /순서를 맞추려면 (.+?) 명령으로 기다립니다/.exec(await mine.before('gh pr merge 8 --merge', 'eight'))
    return { mine, command }
  }))
  release.update() // 안내를 받은 뒤 새 판으로 바뀌고 옛 판은 치워졌다.
  const running = waits.map(({ mine, command }) => {
    // 플러그인을 끈 Claude의 셸에는 위키 실행 파일의 이름이 없다.
    const child = spawn('/bin/sh', ['-c', command], { env: { ...mine.own, PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'inherit'] })
    t.after(() => child.kill())
    let said = ''
    child.stdout.setEncoding('utf8').on('data', part => { said += part })
    return { child, ended: once(child, 'close').then(([code]) => ({ code, said })) }
  })
  await delay(600)
  assert.deepEqual(running.map(({ child }) => child.exitCode), [null, null, null, null])
  holder.finish('gh pr merge 7 --squash', 'seven', { ok: false })
  for (const { ended } of running) {
    const { code, said } = await ended
    assert.equal(code, 0)
    assert.deepEqual(JSON.parse(said), { ok: true, resource: 'main', ready: true })
  }
})

test('지켜보는 프로세스는 공동 판이 없어지면 판을 다시 만들지 않고 그만둔다', async t => {
  const { talk, dir } = talks(t)
  const mine = talk('claude', '내 작업')
  await mine.before('gh pr merge 5 --merge', 'gone')
  closeTalk(mine)
  let looked = 0
  await observeCommand(mine.own, openJobs(dir)[0], { wait: () => {
    assert.equal(++looked, 1)
    fs.rmSync(dir, { recursive: true })
  } })
  assert.equal(fs.existsSync(dir), false)
})
